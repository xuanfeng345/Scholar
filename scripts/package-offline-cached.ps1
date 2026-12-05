param([string]$Runtime = '')
$ErrorActionPreference='Stop'
$ScholarRoot=Split-Path -Parent $PSScriptRoot
if(-not $Runtime){$Runtime=Join-Path $ScholarRoot 'src-tauri\target\.tauri\x64\199041ce-790a-4bbc-9111-b81b4c926e9f\MicrosoftEdgeWebView2RuntimeInstallerX64.exe'}
$ScholarRuntime=[IO.Path]::GetFullPath($Runtime)
$ScholarCache=[IO.Path]::GetFullPath((Join-Path $ScholarRoot 'src-tauri\target\.tauri'))+'\'
if(-not $ScholarRuntime.StartsWith($ScholarCache,[StringComparison]::OrdinalIgnoreCase) -or $ScholarRuntime -match '["$\r\n]'){throw 'Runtime must be an unambiguous file inside the local Tauri cache.'}
$ScholarSignature=Get-AuthenticodeSignature -LiteralPath $ScholarRuntime
if($ScholarSignature.Status -ne 'Valid' -or $ScholarSignature.SignerCertificate.Subject -notmatch 'CN=Microsoft Corporation,'){throw 'Cached runtime does not have a valid Microsoft signature.'}
$ScholarGenerated=Join-Path $ScholarRoot 'src-tauri\target\release\nsis\x64'
$ScholarTemplate=Get-Content -LiteralPath (Join-Path $ScholarGenerated 'installer.nsi') -Raw -Encoding UTF8
$ScholarChanges=@(
    @('!define INSTALLWEBVIEW2MODE "downloadBootstrapper"','!define INSTALLWEBVIEW2MODE "offlineInstaller"'),
    @('!define WEBVIEW2INSTALLERPATH ""',('!define WEBVIEW2INSTALLERPATH "'+$ScholarRuntime+'"')),
    @('SetCompressor /SOLID "lzma"','SetCompressor /SOLID "zlib"')
)
foreach($ScholarChange in $ScholarChanges){
    if(([regex]::Matches($ScholarTemplate,[regex]::Escape($ScholarChange[0]))).Count -ne 1){throw 'Generated Tauri template changed; inspect it before using this fallback.'}
    $ScholarTemplate=$ScholarTemplate.Replace($ScholarChange[0],$ScholarChange[1])
}
if($ScholarTemplate -notmatch '!define OUTFILE "nsis-output.exe"'){throw 'Unexpected NSIS output path.'}
$ScholarWork=Join-Path $ScholarRoot ('.build\offline-nsis\run-'+(Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Path $ScholarWork -Force | Out-Null
Get-ChildItem -LiteralPath $ScholarGenerated | ForEach-Object {Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $ScholarWork $_.Name) -Recurse -Force}
[IO.File]::WriteAllText((Join-Path $ScholarWork 'installer.nsi'),$ScholarTemplate,[Text.UTF8Encoding]::new($true))
Push-Location -LiteralPath $ScholarWork
try {
    & (Join-Path $ScholarRoot 'src-tauri\target\.tauri\NSIS\makensis.exe') -INPUTCHARSET UTF8 -OUTPUTCHARSET UTF8 -V2 installer.nsi
    if($LASTEXITCODE -ne 0){throw 'Offline installer assembly failed.'}
    $ScholarOutput=Join-Path $ScholarWork 'nsis-output.exe'
    if((Get-Item -LiteralPath $ScholarOutput).Length -lt 200000000){throw 'Offline package is unexpectedly small.'}
    $ScholarFinal=Join-Path $ScholarRoot 'releases\Scholar_0.1.0_x64-offline-setup.exe'
    Copy-Item -LiteralPath $ScholarOutput -Destination $ScholarFinal -Force
    @{method='generated Tauri NSIS template with cached signed runtime';runtime=(Get-FileHash -LiteralPath $ScholarRuntime -Algorithm SHA256).Hash;signer=$ScholarSignature.SignerCertificate.Subject;installer=(Get-FileHash -LiteralPath $ScholarFinal -Algorithm SHA256).Hash;script=(Get-FileHash -LiteralPath (Join-Path $ScholarWork 'installer.nsi') -Algorithm SHA256).Hash} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $ScholarRoot '.build\logs\offline-package.json') -Encoding UTF8
    Write-Output 'Offline package assembled with verified cached Microsoft runtime; no installer was executed.'
} finally {Pop-Location}
