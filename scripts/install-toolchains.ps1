param([Parameter(Mandatory=$true)][ValidateSet('Rust','Msvc')][string]$Component)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\env.ps1"
$ScholarDownloads = Join-Path $ScholarRoot '.build\downloads'
$ScholarVerification = Get-Content -LiteralPath (Join-Path $ScholarDownloads 'verified.json') -Raw | ConvertFrom-Json
if ($Component -eq 'Rust') {
    $ScholarInstaller = Join-Path $ScholarDownloads 'rustup-init.exe'
    if ((Get-FileHash -LiteralPath $ScholarInstaller -Algorithm SHA256).Hash -ne $ScholarVerification.rustup_sha256) { throw 'Rust installer changed since verification' }
    $env:RUSTUP_INIT_SKIP_MSVC_CHECK = '1'
    & $ScholarInstaller -y --profile minimal --default-host x86_64-pc-windows-msvc --default-toolchain 1.99.1 --no-modify-path
    if ($LASTEXITCODE -ne 0) { throw "rustup exited $LASTEXITCODE" }
    & (Join-Path $env:CARGO_HOME 'bin\rustc.exe') --version
    & (Join-Path $env:CARGO_HOME 'bin\cargo.exe') --version
} else {
    $ScholarInstaller = Join-Path $ScholarDownloads 'vs_buildtools.exe'
    if ((Get-FileHash -LiteralPath $ScholarInstaller -Algorithm SHA256).Hash -ne $ScholarVerification.vs_sha256) { throw 'MSVC installer changed since verification' }
    $ScholarInstallArgs = @('--quiet','--wait','--norestart','--nocache',
        '--installPath',(Join-Path $ScholarRoot '.tools\BuildTools'),
        '--path',('cache=' + (Join-Path $ScholarRoot '.cache\vs-packages')),
        '--path',('shared=' + (Join-Path $ScholarRoot '.tools\MicrosoftShared')),
        '--add','Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
        '--add','Microsoft.VisualStudio.Component.Windows11SDK.26100')
    $ScholarProcess = Start-Process -FilePath $ScholarInstaller -ArgumentList $ScholarInstallArgs -WindowStyle Hidden -PassThru -Wait
    @{component='msvc';exit_code=$ScholarProcess.ExitCode;finished_at=(Get-Date).ToUniversalTime().ToString('o')} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $ScholarRoot '.build\logs\msvc-install-result.json')
    if ($ScholarProcess.ExitCode -notin @(0,3010)) { throw "MSVC installer exited $($ScholarProcess.ExitCode); inspect .build\temp\dd_* logs" }
    Get-Content -LiteralPath (Join-Path $ScholarRoot '.build\logs\msvc-install-result.json')
}
