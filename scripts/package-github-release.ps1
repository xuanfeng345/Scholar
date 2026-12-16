param(
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9-]+/[A-Za-z0-9_.-]+$')][string]$Repository,
    [Parameter(Mandatory)][string]$SigningKey,
    [Parameter(Mandatory)][string]$NotesFile
)

$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/env.ps1"
$config = Get-Content -LiteralPath "$ScholarRoot/src-tauri/tauri.conf.json" -Raw | ConvertFrom-Json
$version = $config.version
$cargo = Get-Content -LiteralPath "$ScholarRoot/src-tauri/Cargo.toml" -Raw
$cargoVersion = [regex]::Match($cargo, '(?m)^version\s*=\s*"([^"]+)"').Groups[1].Value
if ($cargoVersion -ne $version) { throw 'Tauri and Rust versions must match.' }
$notes = (Get-Content -LiteralPath $NotesFile -Raw -Encoding UTF8).Trim()
if ($notes.Length -gt 1200) { throw 'Keep release notes within 1200 characters.' }
$private = (Resolve-Path -LiteralPath $SigningKey).Path
$releasePage = "https://github.com/$Repository/releases"
$assets = "$releasePage/download/v$version"
$env:SCHOLAR_UPDATE_FEED = "$releasePage/latest/download/latest.json"
$env:SCHOLAR_UPDATE_RELEASES_PAGE = $releasePage
$env:SCHOLAR_UPDATE_PUBLIC_KEY = (Get-Content -LiteralPath "$private.pub" -Raw).Trim()
$work = Join-Path $ScholarRoot ".build/github-portable/$version"
$output = Join-Path $ScholarRoot "releases/github-v$version"
$python = Join-Path $ScholarRoot '.venv/Scripts/python.exe'

Push-Location -LiteralPath $ScholarRoot
try {
    $vs = Join-Path $ScholarRoot '.tools/BuildTools/Common7/Tools/Launch-VsDevShell.ps1'
    if (Test-Path -LiteralPath $vs) { & $vs -Arch amd64 -HostArch amd64 -SkipAutomaticLocation }
    & "$PSScriptRoot/package-parser.ps1"
    $runtime = Join-Path $work ("runtime-" + [Guid]::NewGuid().ToString("N"))
    & "$PSScriptRoot/prepare-local-translation.ps1" -RuntimeDirectory $runtime
    npm run build
    if ($LASTEXITCODE) { throw 'Frontend build failed.' }
    cargo build --release --manifest-path src-tauri/Cargo.toml --locked --features custom-protocol
    if ($LASTEXITCODE) { throw 'Windows build failed.' }
    & $python scripts/package-portable-translation.py --engine $runtime `
        --mpl .build/mozilla-translation-MPL-2.0.txt --output $work
    if ($LASTEXITCODE) { throw 'Portable packaging failed.' }
    & $python scripts/package-setup.py --portable "$work/Scholar-Windows-x64.zip" `
        --layout .build/layout-for-setup --output $output --mirror $assets
    if ($LASTEXITCODE) { throw 'Installer packaging failed.' }
    $installer = Join-Path $output 'ScholarSetup.exe'
    # Bind OTA signatures to the app version as well as to the installer bytes.
    & ./node_modules/.bin/tauri.cmd signer sign --private-key-path $private --app-version $version $installer | Out-Null
    if ($LASTEXITCODE) { throw 'Installer signing failed.' }
    @{
        version = $version
        notes = $notes
        pub_date = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')
        platforms = @{
            'windows-x86_64' = @{
                url = "$assets/ScholarSetup.exe"
                signature = (Get-Content -LiteralPath "$installer.sig" -Raw).Trim()
            }
        }
    } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath "$output/latest.json" -Encoding utf8NoBOM
    $files = @('ScholarSetup.exe', 'ScholarSetup.exe.sig', 'latest.json') + @(
        Get-ChildItem -LiteralPath $output -Filter "Scholar-$version-x64-*.zip" -File | ForEach-Object Name
    )
    $files | ForEach-Object {
        $hash = (Get-FileHash -LiteralPath (Join-Path $output $_) -Algorithm SHA256).Hash.ToLowerInvariant()
        "$hash  $_"
    } | Set-Content -LiteralPath "$output/SHA256SUMS.txt" -Encoding ascii
    Write-Output $output
} finally {
    Pop-Location
}
