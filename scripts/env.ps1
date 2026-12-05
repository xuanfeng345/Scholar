# Dot-source from another project script: . "$PSScriptRoot\env.ps1"
$ScholarRoot = Split-Path -Parent $PSScriptRoot
$env:RUSTUP_HOME = Join-Path $ScholarRoot '.tools\rustup'
$env:CARGO_HOME = Join-Path $ScholarRoot '.tools\cargo'
$env:CARGO_TARGET_DIR = Join-Path $ScholarRoot 'src-tauri\target'
$env:npm_config_cache = Join-Path $ScholarRoot '.cache\npm'
$env:PNPM_HOME = Join-Path $ScholarRoot '.tools\pnpm'
$env:PIP_CACHE_DIR = Join-Path $ScholarRoot '.cache\pip'
$env:TEMP = Join-Path $ScholarRoot '.build\temp'
$env:TMP = $env:TEMP
$env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $ScholarRoot '.cache\webview2-dev'
$env:PATH = "$env:CARGO_HOME\bin;$env:PNPM_HOME;$env:PATH"
$env:RUSTUP_INIT_SKIP_PATH_CHECK = 'yes'
foreach ($ScholarDirectory in @($env:TEMP, $env:npm_config_cache, $env:PIP_CACHE_DIR, (Join-Path $ScholarRoot '.build\downloads'), (Join-Path $ScholarRoot '.build\logs'))) {
    New-Item -ItemType Directory -Path $ScholarDirectory -Force | Out-Null
}
