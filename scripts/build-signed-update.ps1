param(
    [Parameter(Mandatory)][string]$InstallerBaseUrl,
    [string]$NotesFile
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/env.ps1"
$env:PATH = "$ScholarRoot/.tools/pnpm/node_modules/.bin;$env:PATH"

foreach ($name in 'SCHOLAR_UPDATE_FEED', 'SCHOLAR_UPDATE_RELEASES_PAGE', 'SCHOLAR_UPDATE_PUBLIC_KEY', 'TAURI_SIGNING_PRIVATE_KEY') {
    if ([string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($name))) {
        throw "Missing required release setting: $name"
    }
}
foreach ($value in $InstallerBaseUrl, $env:SCHOLAR_UPDATE_FEED, $env:SCHOLAR_UPDATE_RELEASES_PAGE) {
    $url = $null
    if (![Uri]::TryCreate($value, [UriKind]::Absolute, [ref]$url) -or $url.Scheme -ne 'https' -or !$url.Host -or $url.UserInfo -or $url.Fragment) {
        throw 'Release URLs must be HTTPS and cannot contain user information or fragments.'
    }
}
if (([Uri]$InstallerBaseUrl).Query) {
    throw 'InstallerBaseUrl must be a directory URL without a query string.'
}

$config = Get-Content -LiteralPath "$ScholarRoot/src-tauri/tauri.conf.json" -Raw | ConvertFrom-Json
$version = $config.version
$cargo = Get-Content -LiteralPath "$ScholarRoot/src-tauri/Cargo.toml" -Raw
$cargoVersion = [regex]::Match($cargo, '(?m)^version\s*=\s*"([^"]+)"').Groups[1].Value
if ($cargoVersion -ne $version) { throw 'Tauri and Rust versions must match.' }
$notes = if ($NotesFile) { Get-Content -LiteralPath $NotesFile -Raw } else { '' }
if ($notes.Length -gt 1200) { throw 'Keep release notes within 1200 characters.' }

$output = Join-Path $ScholarRoot ".build/signed-updates/$version"
New-Item -ItemType Directory -Path $output -Force | Out-Null
$overlay = Join-Path $output "tauri.release.json"
@{
    bundle = @{ createUpdaterArtifacts = $true }
    plugins = @{ updater = @{ pubkey = $env:SCHOLAR_UPDATE_PUBLIC_KEY.Trim(); requireSignedVersion = $true } }
} | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $overlay -Encoding utf8NoBOM
$env:CARGO_TARGET_DIR = Join-Path $output 'target'
Push-Location -LiteralPath $ScholarRoot
try {
    & ./node_modules/.bin/tauri.cmd build --target x86_64-pc-windows-msvc --bundles nsis --config $overlay -- --locked --offline
    if ($LASTEXITCODE -ne 0) { throw 'Signed Tauri build failed.' }
} finally {
    Pop-Location
}
$installer = @(Get-ChildItem -LiteralPath "$env:CARGO_TARGET_DIR/x86_64-pc-windows-msvc/release/bundle/nsis" -Filter "*_${version}_*-setup.exe" -File)
if ($installer.Count -ne 1) { throw 'Expected one NSIS installer for this version.' }
$signature = "$($installer[0].FullName).sig"
if (!(Test-Path -LiteralPath $signature -PathType Leaf)) { throw 'The generated installer signature is missing.' }
$assetUrl = $InstallerBaseUrl.TrimEnd('/') + '/' + [Uri]::EscapeDataString($installer[0].Name)
@{
    version = $version
    notes = $notes
    pub_date = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')
    platforms = @{
        'windows-x86_64' = @{
            url = $assetUrl
            signature = (Get-Content -LiteralPath $signature -Raw).Trim()
        }
    }
} | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath "$output/latest.json" -Encoding utf8NoBOM
Copy-Item -LiteralPath $installer[0].FullName, $signature -Destination $output -Force
Write-Output "Signed release files and latest.json: $output"

