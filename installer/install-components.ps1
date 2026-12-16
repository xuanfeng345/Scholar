param(
    [Parameter(Mandatory)][string]$InstallDirectory,
    [Parameter(Mandatory)][string]$InstallerDirectory,
    [Parameter(Mandatory)][string]$Manifest,
    [string]$ErrorLog,
    [switch]$Update
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.IO.Compression.FileSystem

function Assert-PlainDirectory([string]$directory) {
    $cursor = Get-Item -LiteralPath $directory -Force
    while ($cursor) {
        if ($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw "安装路径包含重定向目录：$($cursor.FullName)"
        }
        $cursor = $cursor.Parent
    }
}

function Get-VerifiedPackage($component, [string]$stage) {
    $local = Join-Path $InstallerDirectory $component.file
    if (Test-Path -LiteralPath $local -PathType Leaf) {
        $file = $local
    } elseif ($component.url) {
        Write-Host "正在下载 $($component.label)…"
        $file = Join-Path $stage $component.file
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        Invoke-WebRequest -UseBasicParsing -Uri $component.url -OutFile $file -TimeoutSec 3600 | Out-Null
    } else {
        throw "缺少 $($component.file)。请将组件包与 ScholarSetup.exe 放在同一文件夹。"
    }
    $algorithm = [Security.Cryptography.SHA256]::Create()
    $stream = [IO.File]::OpenRead($file)
    try { $hash = [BitConverter]::ToString($algorithm.ComputeHash($stream)).Replace('-', '') }
    finally { $stream.Dispose(); $algorithm.Dispose() }
    if ((Get-Item -LiteralPath $file).Length -ne [long]$component.bytes -or $hash -ne $component.sha256) {
        throw "$($component.label)校验失败。请重新下载组件。"
    }
    return $file
}

function Install-WebView([string]$stage) {
    $client = 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
    foreach ($hive in @('HKCU:', 'HKLM:')) {
        foreach ($key in @($client, $client.Replace('SOFTWARE\', 'SOFTWARE\WOW6432Node\'))) {
            $entry = Get-ItemProperty -LiteralPath "$hive\$key" -Name pv -ErrorAction SilentlyContinue
            if ($entry.pv -and $entry.pv -ne '0.0.0.0') { return }
        }
    }
    Write-Output '正在安装 Microsoft Edge WebView2…'
    $bootstrapper = Join-Path $stage 'WebView2Setup.exe'
    Invoke-WebRequest -UseBasicParsing -Uri 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $bootstrapper -TimeoutSec 120
    Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Security/Microsoft.PowerShell.Security.psd1')
    $signature = Get-AuthenticodeSignature -LiteralPath $bootstrapper
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '\bCN=Microsoft Corporation\b') {
        throw 'WebView2 安装程序签名校验失败。'
    }
    $process = Start-Process -FilePath $bootstrapper -ArgumentList '/silent','/install' -WindowStyle Hidden -PassThru -Wait
    if ($process.ExitCode -notin @(0, 3010)) { throw "WebView2 安装失败（$($process.ExitCode)）。" }
}

$stage = $null
$canCleanStage = $true
$install = [IO.Path]::GetFullPath($InstallDirectory).TrimEnd('\')
try {
    $config = Get-Content -LiteralPath $Manifest -Raw -Encoding UTF8 | ConvertFrom-Json
    $parent = [IO.Path]::GetDirectoryName($install)
    if (!$parent -or $install -eq [IO.Path]::GetPathRoot($install).TrimEnd('\')) { throw '请选择一个用于安装 Scholar 的文件夹。' }
    $ancestor = $parent
    while (!(Test-Path -LiteralPath $ancestor -PathType Container)) { $ancestor = [IO.Path]::GetDirectoryName($ancestor) }
    Assert-PlainDirectory $ancestor
    [void][IO.Directory]::CreateDirectory($parent)

    $ownership = Join-Path $install 'ScholarManagedInstall.json'
    if (Test-Path -LiteralPath $install -PathType Container) {
        Assert-PlainDirectory $install
        if (!(Test-Path -LiteralPath $ownership -PathType Leaf) -and
            (Get-ChildItem -LiteralPath $install -Force | Where-Object Name -ne 'Library' | Select-Object -First 1)) {
            throw '该目录已有其他文件。请选择空文件夹或现有的 Scholar 安装目录。'
        }
    }
    $app = Join-Path $install 'Scholar.exe'
    $running = @(Get-Process -Name Scholar -ErrorAction SilentlyContinue | Where-Object Path -eq $app)
    if ($Update -and $running.Count) {
        foreach ($process in $running) { $null = $process.WaitForExit(10000) }
        $running = @(Get-Process -Name Scholar -ErrorAction SilentlyContinue | Where-Object Path -eq $app)
    }
    if ($running.Count) {
        throw '请先关闭正在运行的 Scholar。'
    }

    $stage = Join-Path $parent ('.scholar-setup-' + [guid]::NewGuid().ToString('N'))
    $expanded = Join-Path $stage 'payload'
    [void][IO.Directory]::CreateDirectory($expanded)
    foreach ($component in $config.components) {
        $zip = Get-VerifiedPackage $component $stage
        Write-Output "正在解压 $($component.label)…"
        [IO.Compression.ZipFile]::ExtractToDirectory($zip, $expanded)
    }
    Install-WebView $stage
    if (!(Test-Path -LiteralPath (Join-Path $expanded 'Scholar.exe') -PathType Leaf) -or
        !(Test-Path -LiteralPath (Join-Path $expanded 'translation-engine/node.exe') -PathType Leaf) -or
        !(Test-Path -LiteralPath (Join-Path $expanded 'layout-engine/python.exe') -PathType Leaf) -or
        !(Test-Path -LiteralPath (Join-Path $expanded 'layout-engine/profile/.cache/babeldoc/models/doclayout_yolo_docstructbench_imgsz1024.onnx') -PathType Leaf)) {
        throw '组件包内容不完整。'
    }

    # Reuse the offline language pair from older installations.
    $legacy = $install
    foreach ($part in @('translation-engine','models','en_zh-Hans')) {
        $legacy = Join-Path $legacy $part
        if (!(Test-Path -LiteralPath $legacy)) { break }
        $old = Get-Item -LiteralPath $legacy -Force
        if (!$old.PSIsContainer -or ($old.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw '旧版模型目录异常，已停止升级。' }
    }
    if ((Split-Path -Leaf $legacy) -eq 'en_zh-Hans' -and (Test-Path -LiteralPath $legacy)) {
        $saved = Join-Path $expanded 'translation-engine/models/en_zh-Hans'
        [void][IO.Directory]::CreateDirectory($saved)
        foreach ($entry in Get-ChildItem -LiteralPath $legacy -File) {
            if (($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $entry.Extension -notin '.bin','.onnx','.json','.spm') { continue }
            Copy-Item -LiteralPath $entry.FullName -Destination $saved
        }
    }
    $config.version | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $expanded 'ScholarManagedInstall.json') -Encoding UTF8
    if (!(Test-Path -LiteralPath $install)) {
        [IO.Directory]::Move($expanded, $install)
    } else {
        $backup = Join-Path $stage 'previous'
        [void][IO.Directory]::CreateDirectory($backup)
        $moved = New-Object 'System.Collections.Generic.List[string]'
        $replaced = New-Object 'System.Collections.Generic.List[string]'
        $canCleanStage = $false
        try {
            foreach ($item in Get-ChildItem -LiteralPath $expanded -Force) {
                $target = Join-Path $install $item.Name
                if (Test-Path -LiteralPath $target) {
                    $previous = Get-Item -LiteralPath $target -Force
                    if ($previous.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "安装组件被重定向：$($item.Name)" }
                    Move-Item -LiteralPath $target -Destination (Join-Path $backup $item.Name)
                    $replaced.Add($item.Name)
                }
                Move-Item -LiteralPath $item.FullName -Destination $target
                $moved.Add($item.Name)
            }
            $canCleanStage = $true
        } catch {
            foreach ($name in $moved) { Move-Item -LiteralPath (Join-Path $install $name) -Destination (Join-Path $expanded $name) }
            foreach ($name in $replaced) { Move-Item -LiteralPath (Join-Path $backup $name) -Destination (Join-Path $install $name) }
            $canCleanStage = $true
            throw
        }
    }
    Write-Output 'Scholar 及翻译、排版组件已安装。可在「离线翻译」中下载语言包。'
} catch {
    Write-Output $_.Exception.Message
    if ($ErrorLog) { $_ | Out-String | Set-Content -LiteralPath $ErrorLog -Encoding UTF8 -ErrorAction SilentlyContinue }
    exit 1
} finally {
    if ($canCleanStage -and $stage -and (Test-Path -LiteralPath $stage -PathType Container)) {
        $resolved = (Resolve-Path -LiteralPath $stage).Path
        if ([IO.Path]::GetDirectoryName($resolved) -eq $parent -and [IO.Path]::GetFileName($resolved) -match '^\.scholar-setup-[a-f0-9]{32}$') {
            Remove-Item -LiteralPath $resolved -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}
