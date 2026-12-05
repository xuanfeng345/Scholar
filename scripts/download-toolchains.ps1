$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\env.ps1"
$ScholarDownloads = Join-Path $ScholarRoot '.build\downloads'
$ScholarFiles = @(
    @{ Name = 'rustup-init.exe'; Url = 'https://static.rust-lang.org/rustup/dist/x86_64-pc-windows-msvc/rustup-init.exe' },
    @{ Name = 'rustup-init.exe.sha256'; Url = 'https://static.rust-lang.org/rustup/dist/x86_64-pc-windows-msvc/rustup-init.exe.sha256' },
    @{ Name = 'vs_buildtools.exe'; Url = 'https://aka.ms/vs/17/release/vs_buildtools.exe' }
)
foreach ($ScholarFile in $ScholarFiles) {
    $ScholarDestination = Join-Path $ScholarDownloads $ScholarFile.Name
    Invoke-WebRequest -Uri $ScholarFile.Url -OutFile $ScholarDestination
    Get-Item -LiteralPath $ScholarDestination | Select-Object Name, Length
}
$ScholarExpectedHash = ((Get-Content -LiteralPath (Join-Path $ScholarDownloads 'rustup-init.exe.sha256') -Raw).Trim() -split '\s+')[0]
$ScholarRustHash = (Get-FileHash -LiteralPath (Join-Path $ScholarDownloads 'rustup-init.exe') -Algorithm SHA256).Hash
if ($ScholarRustHash -ne $ScholarExpectedHash) { throw 'Rust installer checksum mismatch' }
$ScholarVsSignature = Get-AuthenticodeSignature -LiteralPath (Join-Path $ScholarDownloads 'vs_buildtools.exe')
if ($ScholarVsSignature.Status -ne 'Valid' -or $ScholarVsSignature.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation') { throw 'Microsoft installer signature validation failed' }
@{
    checked_at = (Get-Date).ToUniversalTime().ToString('o')
    rustup_sha256 = $ScholarRustHash
    vs_sha256 = (Get-FileHash -LiteralPath (Join-Path $ScholarDownloads 'vs_buildtools.exe') -Algorithm SHA256).Hash
    vs_signature = $ScholarVsSignature.Status.ToString()
    vs_signer = $ScholarVsSignature.SignerCertificate.Subject
} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $ScholarDownloads 'verified.json') -Encoding utf8
Get-Content -LiteralPath (Join-Path $ScholarDownloads 'verified.json')
